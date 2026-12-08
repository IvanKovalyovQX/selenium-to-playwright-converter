import org.junit.Test;
import static org.junit.Assert.assertEquals;

public class SearchTest {
    private WebDriver driver;

    @Test
    public void searchShowsResults() {
        driver.get("https://shop.example.com/search");
        driver.findElement(By.id("q")).sendKeys("shoes");
        driver.findElement(By.id("go")).click();
        assertEquals("12 results", driver.findElement(By.cssSelector(".hits")).getText());
    }
}
